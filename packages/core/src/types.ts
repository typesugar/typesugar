/**
 * Core types for the typesugar macro system
 */

import type { OptOutFeature } from "./resolution-scope.js";
import * as ts from "typescript";

// ============================================================================
// Macro Kinds
// ============================================================================

export type MacroKind =
  | "expression"
  | "attribute"
  | "derive"
  | "labeled-block"
  | "tagged-template"
  | "type";

// ============================================================================
// Macro Context - Available to all macros during expansion
// ============================================================================

import type { HygieneContext } from "./hygiene.js";
import type { TypeclassRef } from "./typeclass-ref.js";

export interface MacroContext {
  /** The TypeScript Program instance */
  program: ts.Program;

  /** Type checker for semantic analysis */
  typeChecker: ts.TypeChecker;

  /** Current source file being processed */
  sourceFile: ts.SourceFile;

  /** TypeScript factory for creating nodes */
  factory: ts.NodeFactory;

  /** The transformer context */
  transformContext: ts.TransformationContext;

  /** Hygiene context for scoped identifier generation */
  hygiene: HygieneContext;

  /**
   * Is the code being expanded for the type check only, as the branch that `cfg()` doesn't take
   * is? Its expansion isn't in the JavaScript, and what a macro reports in it is dropped. A macro
   * that runs code returns its call as it is.
   */
  readonly isOnlyChecked?: boolean;

  // -------------------------------------------------------------------------
  // Node Creation Utilities
  // -------------------------------------------------------------------------

  /** Create an identifier node */
  createIdentifier(name: string): ts.Identifier;

  /** Create a numeric literal */
  createNumericLiteral(value: number): ts.NumericLiteral;

  /** Create a string literal */
  createStringLiteral(value: string): ts.StringLiteral;

  /** Create a boolean literal (true/false) */
  createBooleanLiteral(value: boolean): ts.Expression;

  /** Create an array literal from expressions */
  createArrayLiteral(elements: ts.Expression[]): ts.ArrayLiteralExpression;

  /** Create an object literal from properties */
  createObjectLiteral(
    properties: Array<{ name: string; value: ts.Expression }>
  ): ts.ObjectLiteralExpression;

  /** Parse a code string into an expression */
  parseExpression(code: string): ts.Expression;

  /** Parse a code string into statements */
  parseStatements(code: string): ts.Statement[];

  // -------------------------------------------------------------------------
  // Type Utilities
  // -------------------------------------------------------------------------

  /** Get the type of a node */
  getTypeOf(node: ts.Node): ts.Type;

  /** Get the type of a node as a string */
  getTypeString(node: ts.Node): string;

  /** Check if a type is assignable to another */
  isAssignableTo(source: ts.Type, target: ts.Type): boolean;

  /** Get properties of a type */
  getPropertiesOfType(type: ts.Type): ts.Symbol[];

  /** Get the symbol of a node */
  getSymbol(node: ts.Node): ts.Symbol | undefined;

  // -------------------------------------------------------------------------
  // Diagnostics
  // -------------------------------------------------------------------------

  /** Report a compile-time error */
  reportError(node: ts.Node, message: string): void;

  /** Report a compile-time warning */
  reportWarning(node: ts.Node, message: string): void;

  /** Create a rich diagnostic builder for structured error reporting */
  diagnostic(
    descriptor: import("./diagnostics.js").DiagnosticDescriptor
  ): import("./diagnostics.js").DiagnosticBuilder;

  /**
   * Return the list of diagnostics emitted so far in this macro context.
   * Primarily intended for tests that exercise macro expansion and want to
   * assert on emitted diagnostics; production callers should rely on the
   * pipeline-level diagnostic surface instead. Returns a fresh array — safe
   * to mutate without affecting the context's internal state.
   */
  getDiagnostics(): MacroDiagnostic[];

  // -------------------------------------------------------------------------
  // File dependencies
  // -------------------------------------------------------------------------

  /**
   * Record that this expansion read `absolutePath` (a schema, a data file).
   * The host re-expands this source file when that file changes: the
   * pipeline cache, the bundler's watch list and the language service all
   * track it. Call it before the read. TypeScript files the source imports are
   * tracked already; for one whose source the macro looks into, record that
   * with `recordCrossFileRead` instead.
   */
  addDependency(absolutePath: string): void;

  /**
   * Say that this expansion rests on something that has another value next time and
   * that no `addDependency` describes: the time, a random number, the answer of a
   * server. The file is then expanded on every run, also when a cache is on.
   * @param reason - what it is, for the verbose log: `"the time"`
   */
  doNotCache(reason: string): void;

  // -------------------------------------------------------------------------
  // Compile-Time Evaluation
  // -------------------------------------------------------------------------

  /** Evaluate an expression at compile time */
  evaluate(node: ts.Node): ComptimeValue;

  /** Check if a node can be evaluated at compile time */
  isComptime(node: ts.Node): boolean;

  // -------------------------------------------------------------------------
  // Unique Name Generation
  // -------------------------------------------------------------------------

  /** Generate a unique identifier to avoid name collisions */
  generateUniqueName(prefix: string): ts.Identifier;

  /**
   * Try to use a short preferred name; fall back to `generateUniqueName` on collision.
   *
   * Checks if `preferred` conflicts with any binding visible in the current
   * source file (imports, top-level declarations, parameter names). If no
   * conflict, returns an identifier with the preferred name. Otherwise
   * delegates to `generateUniqueName(preferred)`.
   */
  tryShortName(preferred: string): ts.Identifier;

  // -------------------------------------------------------------------------
  // Reference Hygiene
  // -------------------------------------------------------------------------

  /**
   * Get a safe reference to an external symbol.
   *
   * Uses three-tier resolution to detect conflicts:
   * - Tier 0: Known JS globals (Error, Array, JSON, etc.) — always safe
   * - Tier 1: Check file import map — safe if imported from same module
   * - Tier 2: Check local declarations — conflict if declared
   *
   * If a conflict is detected, generates an aliased import instead.
   *
   * @param symbol - The symbol name to reference (e.g., "Eq", "Show")
   * @param from - The module the symbol should come from (e.g., "@typesugar/std")
   * @returns An identifier — either bare (fast path) or aliased (conflict)
   *
   * @example
   * ```typescript
   * // If user has: const Eq = 42;
   * ctx.safeRef("Eq", "@typesugar/std")
   * // Returns: __Eq_ts0__ (alias, not "Eq")
   * // Pending import: import { Eq as __Eq_ts0__ } from "@typesugar/std"
   * ```
   */
  safeRef(symbol: string, from: string): ts.Identifier;

  /**
   * Like {@link safeRef}, but also GUARANTEES the symbol is imported from `from`.
   *
   * `safeRef` only avoids name collisions; in the common "not in scope" case it
   * returns a bare identifier and leaves importing to the caller. Expression
   * macros return an expression (not statements) and so cannot inject an import
   * statement themselves — use this to reference a runtime symbol the source file
   * may not import (e.g. `MatchError`). The pending import is flushed into the
   * file by the transformer.
   *
   * @example
   * ```typescript
   * // Source file does not import MatchError:
   * ctx.ensureImport("MatchError", "@typesugar/std")
   * // Returns: MatchError (bare) + pending: import { MatchError } from "@typesugar/std"
   * ```
   */
  ensureImport(symbol: string, from: string): ts.Identifier;

  /**
   * A reference, emitted at `at`, to the binding `name` has in this file's
   * MODULE scope (a top-level declaration or an import), or undefined when
   * the module scope binds no such value.
   *
   * The bare name when the checker says it means that binding at `at`;
   * otherwise (a parameter or local of the same name shadows it there, or
   * `at` is not a parse-tree node) a protected alias: an aliased re-import
   * for a named/default import, else a module-level `const` alias placed
   * after the binding's declaration. Hygiene for a macro that resolved a
   * same-file declaration and must name it at a call site.
   */
  referenceModuleBinding(name: string, at: ts.Node | undefined): ts.Identifier | undefined;

  /**
   * The name of something declared once at the start of `container`, a block
   * of this file or the file itself: a variable that several expansions share,
   * or a function. `declare` makes it the first time that `key` is asked for
   * in that container. The name is `label`, with a number if the file uses it
   * for something else. Left out of the output if nothing there uses it.
   */
  declareOnce(
    container: ts.Node,
    key: string,
    label: string,
    declare: (name: string) => ts.Statement
  ): ts.Identifier;

  /**
   * What `label` means in this file: the label macro the file's imports bind
   * it to, and the label's own name (`seq` for `doSeq:` after
   * `import { seq as doSeq }`); undefined when the file does not import that
   * label (PEP-066 §6). A macro that tells labels apart (a nested `par:`
   * inside `seq:`, `requires:` vs `ensures:`) asks this instead of comparing
   * label text, so renamed imports work.
   */
  labelBinding(label: string): import("./label-scope.js").LabelBinding | undefined;

  // -------------------------------------------------------------------------
  // Type Confidence
  // -------------------------------------------------------------------------

  /** Check if a type is reliable (not implicit any, not error type) */
  isTypeReliable(type: import("typescript").Type): boolean;

  /** Assert type is reliable; emits diagnostic and returns null if not */
  assertTypeReliable(
    node: import("typescript").Node,
    purpose: string
  ): import("typescript").Type | null;

  // -------------------------------------------------------------------------
  // Tree-Shaking Annotations
  // -------------------------------------------------------------------------

  /**
   * Add a #__PURE__ comment to a node to indicate it has no side effects.
   * Bundlers will drop the result if it's unused.
   */
  markPure<T extends ts.Node>(node: T): T;
}

// ============================================================================
// Compile-Time Values
// ============================================================================

export type ComptimeValue =
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "bigint"; value: bigint } // Finding #14: BigInt support
  | { kind: "null" }
  | { kind: "undefined" }
  | { kind: "array"; elements: ComptimeValue[] }
  | { kind: "object"; properties: Map<string, ComptimeValue> }
  | { kind: "function"; fn: (...args: ComptimeValue[]) => ComptimeValue }
  | { kind: "type"; type: ts.Type }
  | { kind: "error"; message: string };

// ============================================================================
// Macro Definitions
// ============================================================================

/** Base interface for all macro definitions */
export interface MacroDefinitionBase {
  /** Unique name of the macro */
  name: string;

  /** Optional description for documentation */
  description?: string;

  /**
   * The module specifier that exports this macro's placeholder function. The
   * macro is only activated when the user imports the placeholder from this
   * module (or from a barrel that re-exports it).
   *
   * Examples: "typesugar", "typesugar/units"
   *
   * Together with {@link exportName} this is the macro's registry identity:
   * macros from different modules may share a `name` and coexist, and the
   * module the user's import resolves to picks which one expands. The
   * registry refuses a macro without one (TS9707).
   */
  module: string;

  /**
   * The exported name of the placeholder in the source module.
   * Defaults to `name` if not specified.
   * Useful when the macro name differs from the export name. On a derive macro
   * it also says that there is such an export: a `@derive(Name)` tag then needs
   * `Name` or that export imported, and not only something from the package.
   */
  exportName?: string;

  /**
   * The `"use no typesugar <feature>"` opt-out that also turns this macro off,
   * beyond `macros` (which turns off every macro). The `@typeclass`, `@impl`
   * and `summon` family declare `"typeclasses"`. The dispatch checks it once
   * the macro is resolved ({@link isMacroOptedOut}).
   */
  optOutFeature?: OptOutFeature;

  /**
   * The exported function doesn't do the macro's job when it runs: it throws, does nothing, or does
   * only a part of it. Then only a use that expands is right, and one as a value (`const f = myMacro`,
   * `run(myMacro)`) is an error, TS9236. Leave it out for a function that does the macro's job at run time too.
   *
   * Only expression, tagged-template and attribute macros are looked at. Where one export is both an
   * expression and an attribute macro, each has to say it.
   *
   * The macros that need it say so, and not the few that work when they run: a macro package that is
   * published already must not start to give errors because it lacks a new flag.
   */
  mustExpand?: boolean;

  /**
   * Names of macros that must expand before this one on the same node.
   *
   * When multiple attribute/derive macros decorate the same declaration,
   * the transformer uses this to topologically sort them. If macro A
   * declares `expandAfter: ["B"]`, then B's decorator is processed first.
   *
   * This does NOT affect cross-node ordering (the transformer is single-pass,
   * top-to-bottom). For cross-node dependencies, the re-visit mechanism
   * handles macro-generated macro calls automatically.
   *
   * Example: A typeclass-aware derive might declare `expandAfter: ["typeclass"]`
   * to ensure the typeclass companion namespace exists before derivation runs.
   */
  expandAfter?: string[];
}

/** Expression macro - transforms expressions */
export interface ExpressionMacro extends MacroDefinitionBase {
  kind: "expression";

  /**
   * The macro takes the method calls that are chained on its own call: all of them (`true`, as in
   * `match(x).case(42).then("yes")`), or the first (`"first"`, as in `extend(x).show()`; what follows
   * is called on the result). `expand` gets the last call that the macro takes as `callExpr`, and
   * the arguments of the macro's own call as `args`.
   */
  chainable?: boolean | "first";

  /**
   * When true, the transformer expands every macro / rewrite inside the
   * call's arguments FIRST and passes the expanded arguments as `args`
   * (`callExpr` is still the call as written, for its source text and
   * diagnostics). The result is then not visited again: the arguments in it
   * are already expanded, and re-running rewrites on them could apply one
   * twice.
   *
   * Use it for a macro that restructures its argument in a way that would
   * hide the macros inside it, e.g. `assert()`, which wraps every
   * sub-expression as `(values[i] = sub)`: done before expansion, that turned
   * `summon<Show<number>>()` into `(values[i] = summon)()` and gave
   * extension-method receivers a synthetic node the checker cannot type.
   *
   * In the expanded arguments, nodes a nested macro generated are synthetic
   * (`isSyntheticNode`); the rest keep their source positions. Not applied to
   * `chainable` macros.
   */
  expandArgumentsFirst?: boolean;

  /**
   * Expand the macro call into new AST nodes
   * @param ctx - The macro context
   * @param callExpr - The macro call expression (or the last call it takes, if chainable)
   * @param args - The arguments passed to the macro (those of its own call, if chainable)
   */
  expand(
    ctx: MacroContext,
    callExpr: ts.CallExpression,
    args: readonly ts.Expression[]
  ): ts.Expression;
}

/** Attribute macro - transforms declarations */
export interface AttributeMacro extends MacroDefinitionBase {
  kind: "attribute";

  /**
   * Valid targets for this attribute
   */
  validTargets: AttributeTarget[];

  /**
   * Labels that implicitly trigger this attribute macro on an enclosing
   * function/method, even without an explicit decorator. When the transformer
   * sees a function or method whose body contains a labeled block matching one
   * of these labels, at any depth outside nested functions (`requires:` at the
   * top, `assert:` inside an `if`), it applies this attribute macro as if the
   * function were decorated with it. Where a label may stand is the macro's
   * to check.
   *
   * Used by `@contract` so the documented `requires:`/`ensures:` block form
   * works without an explicit `@contract` decorator. The macro only activates
   * when its package is loaded, so unrelated `label:` statements are unaffected
   * unless the owning package is imported.
   */
  triggerLabels?: string[];

  /**
   * The syntax module that exports this macro's trigger labels (PEP-066 §6):
   * a module carrying a `@syntax-labels` marker that exports each label under
   * its own name (`export { marker as requires }`). A file brings a label into
   * scope by importing it from there, by name (renameable:
   * `import { requires as pre }`) or all at once with a side-effect import
   * (`import "<syntaxModule>"`). A label's identity is (this module's
   * package, the label), so two packages may offer the same label.
   *
   * The exact specifier also activates the labels in hosts that cannot
   * resolve modules (in-memory/playground hosts), and feeds the TS9224
   * "label syntax not activated" hint. Required when `triggerLabels` is set.
   */
  syntaxModule?: string;

  /**
   * Expand the attribute macro.
   *
   * `target` is typed as `ts.Node` because in practice the framework hands
   * macros a variety of node shapes (class / interface / type-alias /
   * variable statement / function declaration). Macros that only support
   * specific shapes should narrow via `ts.isXxx` predicates and report a
   * diagnostic on unsupported targets.
   *
   * @param ctx - The macro context
   * @param decorator - The decorator node
   * @param target - The decorated node
   * @param args - Arguments passed to the decorator
   */
  expand(
    ctx: MacroContext,
    decorator: ts.Decorator,
    target: ts.Node,
    args: readonly ts.Expression[]
  ): ts.Node | ts.Node[];

  /**
   * Check a class member or object-literal property that carries this macro as
   * a JSDoc tag (`/** @pure *\/ size() {...}`). A JSDoc tag on a member expands
   * nothing, unless the macro sets `expandsTaggedMembers`. So a macro whose tag
   * is a promise about the member checks it here, and reports what it finds.
   */
  checkMember?(ctx: MacroContext, member: ts.Node): void;

  /**
   * Run `expand` for a JSDoc tag on a class member, a constructor too. Off by
   * default: a macro that takes a `const` or a function may not know what to
   * do with a member.
   */
  expandsTaggedMembers?: boolean;

  /**
   * Pass the list that directly follows the name of this macro's JSDoc tag,
   * `@route("/users")`, as `args`. It can hold only literals, so any other
   * expression in it is an error, and `expand` is not run. Without this, `args`
   * is empty for a tag, and the text after its name is documentation.
   */
  takesTagArguments?: boolean;

  /**
   * What to write instead of an argument that a tag can't pass. It ends the
   * error in place of the general advice: quote it, or use a decorator where
   * `form` allows one.
   */
  tagArgumentsAdvice?: string;

  /**
   * How the macro is written:
   *
   * - `"tag"`: as a JSDoc tag. Its decorator is an error (TS9232) whose fix
   *   writes the tag.
   * - `"decorator"`: as a decorator only. A tag of its name is documentation,
   *   such as `/** @invariant the balance is never negative *\/`.
   * - `"retired"`: as neither. `expand` says what to write instead.
   *
   * By default as either. A decorator is then an error only where TypeScript
   * allows none, such as an interface or a function.
   */
  form?: "tag" | "decorator" | "retired";

  /**
   * Is a JSDoc tag of this name on `target` surely this macro, in a file that
   * doesn't import its package? The tag still does nothing there, but it is
   * then an error (TS9237) and not somebody else's documentation.
   */
  isUseWithoutImport?(target: ts.Node): boolean;

  /**
   * This macro is the older name of the attribute macro given here, which the
   * same package exports. Using it is an error (TS9232), and its fix renames it
   * throughout the file.
   */
  renamedTo?: string;
}

export type AttributeTarget =
  | "class"
  | "method"
  | "property"
  | "function"
  | "parameter"
  | "interface"
  | "type";

/** Derive macro - generates code for types */
export interface DeriveMacro extends MacroDefinitionBase {
  kind: "derive";

  /**
   * Expand the derive macro for a type
   * @param ctx - The macro context
   * @param target - The type being derived
   * @param typeInfo - Extracted type information
   */
  expand(
    ctx: MacroContext,
    target: ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration,
    typeInfo: DeriveTypeInfo
  ): ts.Statement[];

  /**
   * The value names this derive declares next to the type (functions,
   * consts), for checks of the source as written, before they exist: an
   * `import { Circle }` from the module, `export { Circle } from` it, or a
   * call `Circle(2)` is not an error there. Optional: a derive that only
   * generates the `Type.TC` companion declares no names of its own.
   */
  generatedNames?(
    checker: ts.TypeChecker,
    target: ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration
  ): readonly string[];
}

/** Information about a type for derive macros */
export interface DeriveTypeInfo {
  /** Name of the type */
  name: string;

  /** Fields/properties of the type (for product types) */
  fields: DeriveFieldInfo[];

  /** Type parameters if generic */
  typeParameters: ts.TypeParameterDeclaration[];

  /** The original type node */
  type: ts.Type;

  /**
   * The kind of type:
   * - "product": Record/interface/class with fields
   * - "sum": Discriminated union
   * - "primitive": number, string, boolean, etc.
   */
  kind: "product" | "sum" | "primitive";

  /**
   * For sum types: the variants of the union.
   * Each variant has a tag value and its associated fields.
   */
  variants?: DeriveVariantInfo[];

  /**
   * For sum types: the name of the discriminant field (e.g., "kind", "_tag", "type").
   * Used to generate switch statements for exhaustive matching.
   */
  discriminant?: string;

  /**
   * Whether the type is recursive (references itself directly or indirectly).
   * Useful for generating recursive traversals and avoiding infinite loops.
   */
  isRecursive?: boolean;
}

/** Information about a variant in a sum type */
export interface DeriveVariantInfo {
  /** The discriminant value (e.g., "circle", "rect") */
  tag: string;

  /** The type name for this variant (e.g., "Circle", "Rectangle") */
  typeName: string;

  /** The fields of this variant (excluding the discriminant) */
  fields: DeriveFieldInfo[];
}

export interface DeriveFieldInfo {
  /** Field name */
  name: string;

  /** Field type as a string */
  typeString: string;

  /** Field type */
  type: ts.Type;

  /** Is the field optional? */
  optional: boolean;

  /** Is the field readonly? */
  readonly: boolean;

  /**
   * The TypeScript symbol for this field.
   * Used to access JSDoc tags and other declaration-level metadata.
   */
  symbol?: ts.Symbol;
}

/** Tagged template macro - transforms tagged template literals */
export interface TaggedTemplateMacroDef extends MacroDefinitionBase {
  kind: "tagged-template";

  /**
   * The macro also handles a member of its tag: name.member`...` and
   * name["member"]`...`. It reads the member with `tagParts(node.tag)`.
   */
  memberTags?: boolean;

  /**
   * Expand a tagged template literal
   * @param ctx - The macro context
   * @param node - The tagged template expression
   */
  expand(ctx: MacroContext, node: ts.TaggedTemplateExpression): ts.Expression;

  /**
   * Optional compile-time validation of the template
   * @param ctx - The macro context
   * @param node - The tagged template expression
   * @returns true if valid, false to abort expansion
   */
  validate?(ctx: MacroContext, node: ts.TaggedTemplateExpression): boolean;
}

/** Labeled block macro - transforms labeled statement blocks (e.g., `seq: { ... } yield: { ... }`) */
export interface LabeledBlockMacro extends Omit<MacroDefinitionBase, "module"> {
  kind: "labeled-block";

  /** Stands in for {@link syntaxModule}: a label is imported, and not the macro. */
  module?: string;

  /**
   * The label(s) that start this macro block (e.g., "seq" for `seq: { ... }`).
   * Can be a single string or an array of aliases (e.g., ["let", "seq"]).
   */
  label: string | string[];

  /**
   * Labels of this macro that are retired, each with the one to write in its
   * place (`{ let: "seq" }`). Using one is an error (TS9232), and its fix
   * renames it throughout the file.
   */
  retiredLabels?: Readonly<Record<string, string>>;

  /**
   * Optional continuation labels that follow the main block.
   * For example, ["yield", "pure"] means the macro can consume a
   * following `yield: { ... }` or `pure: { ... }` labeled statement.
   */
  continuationLabels?: string[];

  /**
   * The statement the label must be attached to for the macro to apply:
   * `"block"` (the default, `seq: { ... }`) or `"switch"` (`match: switch
   * (x) { ... }`). A label on any other statement is an ordinary JavaScript
   * label and is never a dispatch candidate (`all: for (...)` must not be
   * hijacked).
   */
  statement?: "block" | "switch";

  /**
   * Whether the expansion produces a value (vs. a side-effecting block).
   *
   * Comprehensions like `seq:/yield:`, `par:/yield:` evaluate to a value
   * (a monadic container). When true and the macro is used at statement
   * position (not assigned, not returned), the transformer emits a
   * discarded-value warning — analogous to TypeScript's `no-unused-expressions`
   * but aware that the value may be lazy (Effect, Iterable, etc.) and is
   * therefore almost certainly a bug.
   *
   * Default: false (no warning — for side-effecting labeled blocks). Implied
   * by {@link expandExpression}; set it only for a macro whose `expand`
   * returns an expression statement.
   */
  valueProducing?: boolean;

  /**
   * The syntax module that exports this macro's labels (PEP-066 §6): a module
   * carrying a `@syntax-labels` marker that exports each label under its own
   * name (`export { marker as let }`). A file brings a label into scope by
   * importing it from there, by name (renameable: `import { seq as doSeq }`)
   * or all at once with a side-effect import (`import "<syntaxModule>"`). A
   * label's identity is (this module's package, the label), so two packages
   * may offer the same label. Continuation labels are not exported: they
   * belong to the main label.
   *
   * The exact specifier also activates the labels in hosts that cannot
   * resolve modules (in-memory/playground hosts), and feeds the TS9224
   * "label syntax not activated" hint. Required (or `module`).
   */
  syntaxModule?: string;

  /**
   * The {@link syntaxModule} has nothing the expanded code needs to run. In a
   * file the transformer changed, its side-effect import (`import
   * "<syntaxModule>";`) is removed from the output, so the label syntax costs
   * no runtime import. A module may still export values: an expansion that
   * calls one imports it by name (`ensureImport`), and that named import
   * stays (`@typesugar/std/syntax/do` exports std's do-notation instances,
   * and a static-style `Iterable` comprehension imports `flatMapIterable`).
   * Leave unset for a module whose loading itself does something the output
   * relies on (registers a global, patches a prototype).
   */
  erasableSyntaxModule?: boolean;

  /**
   * Expand the labeled block to statements. A macro defines this,
   * {@link expandExpression}, or both.
   * @param ctx - The macro context
   * @param mainBlock - The main labeled statement (e.g., `seq: { ... }`, or
   *   `match: switch (...) { ... }` for a `statement: "switch"` macro)
   * @param continuation - The optional continuation labeled statement (e.g., `yield: { ... }`)
   * @returns The expansion. On failure, report the error and return `mainBlock`
   *   unchanged: the transformer then keeps the continuation after it.
   */
  expand?(
    ctx: MacroContext,
    mainBlock: ts.LabeledStatement,
    continuation: ts.LabeledStatement | undefined
  ): ts.Statement | ts.Statement[];

  /**
   * Expand the labeled block to a value (PEP-066). With this, the label works
   * in expression position: a `const`/`let` initializer, after `return`, as
   * an arrow body and after `export default` (`const r = sum: { ... }`). The
   * transformer puts the expression there.
   *
   * On its own at statement position, the block uses {@link expand} when the
   * macro has one; otherwise the expression is emitted as a statement, with
   * the TS9222 warning that its value is discarded.
   *
   * Only for labels on a block (not `statement: "switch"`).
   *
   * @returns The value. On failure, report the error and return `undefined`:
   *   the source is left as it was. Throw only for bugs.
   */
  expandExpression?(
    ctx: MacroContext,
    mainBlock: ts.LabeledStatement,
    continuation: ts.LabeledStatement | undefined
  ): ts.Expression | undefined;
}

/**
 * A macro a file uses through a label (PEP-066 §6): a labeled-block macro
 * (`seq:`), or an attribute macro applied by its trigger labels
 * (`requires:`).
 */
export type LabelMacro = LabeledBlockMacro | AttributeMacro;

/** The labels a label macro offers: its block labels, or its trigger labels. */
export function labelsOfMacro(macro: LabelMacro): readonly string[] {
  if (macro.kind === "labeled-block") {
    return Array.isArray(macro.label) ? macro.label : [macro.label];
  }
  return macro.triggerLabels ?? [];
}

/** The folder of the version of `pkg` whose macro is being registered, where that is known. */
export type FolderOf = (pkg: string) => string | undefined;

/** Union of all macro types */
export type MacroDefinition =
  | ExpressionMacro
  | AttributeMacro
  | DeriveMacro
  | TaggedTemplateMacroDef
  | TypeMacro
  | LabeledBlockMacro;

// ============================================================================
// Macro Registry
// ============================================================================

export interface MacroRegistry {
  /** Register a new macro. Throws for one without a `module` ({@link MissingMacroModuleError}). */
  register(macro: MacroDefinition): void;

  /**
   * Get an expression macro by bare name. The bare-name getters return the
   * only macro of that name, or `undefined` when several modules provide it
   * (see {@link getCandidates}).
   */
  getExpression(name: string): ExpressionMacro | undefined;

  /** Get an attribute macro by name */
  getAttribute(name: string): AttributeMacro | undefined;

  /** Get a derive macro by name */
  getDerive(name: string): DeriveMacro | undefined;

  /** Get a tagged template macro by name */
  getTaggedTemplate(name: string): TaggedTemplateMacroDef | undefined;

  /** Get a type macro by name */
  getType(name: string): TypeMacro | undefined;

  /**
   * The label macro whose label `exportName` is exported by `pkg` (the
   * package of its `syntaxModule`): how a label a file imports resolves to a
   * macro (PEP-066 §6). Labeled-block macros and attribute macros with
   * `triggerLabels` both answer here.
   *
   * `files` are those that the import leads to, which say which version of the package is meant, as
   * for {@link copyFor}. Undefined when that version's macros aren't loaded.
   */
  getLabelMacro(pkg: string, exportName: string, files?: Iterable<string>): LabelMacro | undefined;

  /**
   * The label macros whose `syntaxModule` is exactly `specifier`: the
   * resolution-free path for hosts that cannot resolve the import.
   */
  getLabelMacrosForSyntaxModule(specifier: string): readonly LabelMacro[];

  /**
   * Every label macro that offers `label`, from any package. For hints only
   * ("import it from ..."): what a label means in a file is decided by the
   * file's imports, never by this list.
   */
  findLabelMacros(label: string): readonly LabelMacro[];

  /**
   * Look up a macro by its identity: the module it declares and its export
   * name (`exportName ?? name`), optionally restricted to one kind. This is
   * how an import resolves to a macro; two modules' same-named macros are
   * distinct identities (PEP-060 item 8).
   */
  getByModuleExport(
    mod: string,
    exportName: string,
    kind?: MacroDefinition["kind"]
  ): MacroDefinition | undefined;

  /**
   * Runs `load`, which loads a macro package. `folderOf` is asked about each macro it registers.
   * A macro whose identity is held by one that was registered outside `loadFrom` is left out.
   */
  loadFrom<T>(folderOf: FolderOf, load: () => T): T;

  /**
   * Tells that the package in `folder` has the macros that were loaded for the one in `loadedFor`:
   * another version of it, whose macros are in one package that both depend on.
   */
  shareMacros(folder: string, loadedFor: string): void;

  /** The folders of the packages that have a macro which {@link loadFrom} loaded. */
  loadedFolders(): ReadonlySet<string>;

  /**
   * A file of each macro package that the loader finds for an import of `specifier` in `file`. The
   * loader sets it; without one, none is found.
   */
  filesFoundFor: (specifier: string, file: string) => readonly string[];

  /**
   * The version of `macro` that `files` lead to (`filesOfImport`): the first that is loaded.
   * Undefined when that version has no such macro, or none of those that they lead to is loaded: the
   * function that the import leads to is no macro then. `macro` itself when no file is one of the
   * package's, and for a labeled-block macro: {@link getLabelMacro} says which version it is.
   */
  copyFor<M extends MacroDefinition>(macro: M, files: Iterable<string>): M | undefined;

  /**
   * Every macro of `kind` registered under `name` (its `name`, its
   * `exportName`, or — for labeled blocks — one of its labels), in
   * registration order. More than one means several modules provide the
   * name; disambiguate by the file's imports.
   */
  getCandidates(name: string, kind: MacroDefinition["kind"]): readonly MacroDefinition[];

  /** Is any macro of `kind` registered? */
  hasKind(kind: MacroDefinition["kind"]): boolean;

  /** Get all registered macros */
  getAll(): MacroDefinition[];
}

// ============================================================================
// Macro Expansion Result
// ============================================================================

export interface MacroExpansionResult {
  /** Whether expansion was successful */
  success: boolean;

  /** Expanded nodes (if successful) */
  nodes?: ts.Node[];

  /** Diagnostics from expansion */
  diagnostics: MacroDiagnostic[];
}

export interface MacroDiagnostic {
  /** Severity level */
  severity: "error" | "warning" | "info";

  /** Diagnostic message */
  message: string;

  /** Source node that caused the diagnostic */
  node?: ts.Node;

  /** typesugar error code (9001-9999), set by DiagnosticBuilder */
  code?: number;

  /** Optional fix suggestion */
  suggestion?: string;

  /** Notes, help and fixes, set by DiagnosticBuilder */
  data?: import("./diagnostic-data.js").DiagnosticData;
}

// TaggedTemplateMacro is now TaggedTemplateMacroDef, defined above alongside other macro types

// ============================================================================
// Standalone Extension Methods (Scala 3-style concrete type enrichment)
// ============================================================================

/**
 * Information about a standalone extension method for a concrete type.
 *
 * Unlike typeclass-derived extensions (which go through instance resolution),
 * standalone extensions are direct enrichments on concrete types, similar to
 * Scala 3's `extension (n: Int) def isEven = ...`.
 *
 * The rewrite is simpler: no summon/instance lookup, just a direct call to
 * the function a file imports or declares with `@extension`.
 */
export interface StandaloneExtensionInfo {
  /** The method name (e.g., "clamp") */
  methodName: string;
  /**
   * A label for the receiver type (e.g., "number"), for messages only; empty
   * when not known. Never used to decide which receivers an extension serves:
   * that is the first parameter's type, checked by assignability.
   */
  forType: string;
  /**
   * How to reference the function at the call site.
   * If qualifier is set: `qualifier.methodName(receiver, args)`
   * If not: `methodName(receiver, args)`
   */
  qualifier?: string;
  /**
   * For an imported typeclass instance without `@extension` on its import: the import only says
   * that there is such a method. Which instance the call runs is for the lookup of `summon` to say,
   * and `qualifier` is only the import that offers it.
   */
  offers?: OfferedMethod;
}

/** See {@link StandaloneExtensionInfo.offers}. */
export interface OfferedMethod {
  /** The typeclasses that declare the method, of the instances of all such imports. */
  readonly typeclasses: readonly TypeclassRef[];
  /** Those that only inherit it: `Ord`, for the `equals` of an `Eq`. */
  readonly inheriting: readonly TypeclassRef[];
}

// ============================================================================
// Type-Level Macros (for type transformations)
// ============================================================================

export interface TypeMacro extends MacroDefinitionBase {
  kind: "type";

  /**
   * Transform a type reference
   * @param ctx - The macro context
   * @param typeRef - The type reference node
   * @param args - Type arguments
   */
  expand(
    ctx: MacroContext,
    typeRef: ts.TypeReferenceNode,
    args: readonly ts.TypeNode[]
  ): ts.TypeNode;
}
